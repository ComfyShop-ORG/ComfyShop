import { t } from './i18n.ts';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, matchPath, useLocation, useNavigate } from 'react-router';
import { ArrowTopRightIcon, ChevronDownIcon } from '@radix-ui/react-icons';
import { defaultMasonryDensity, MasonryDensityContext } from '@comfyshop/media/density';
import type { MasonryDensity } from '@comfyshop/media/density';
import { Button, DropdownMenu, Logo, Tooltip } from '@comfyshop/ui';
import { CardActions } from '../components/card-actions';
import { NotificationLayer } from '../components/notification';
import { Notify } from '../components/notify';
import type { NoticeAction } from '../components/notify';
import { ProfileAvatar } from '../components/profile-avatar';
import { AccountDialog } from '../features/auth/account-dialog';
import type { AccountSection } from '../features/auth/account-dialog';
import { EmailConfirmDialog } from '../features/auth/email-confirm-dialog';
import { LoginDialog } from '../features/auth/login-dialog';
import type { RequireAuth } from '../features/auth/login-dialog';
import { projectDetailKey } from '../features/projects/project-queries';
import { TeamSwitcher } from '../features/workspace/team-switcher';
import { WorkspaceAccessStatus } from '../features/workspace/workspace-boundary';
import { WorkspaceSearch } from '../features/workspace/workspace-search';
import { AccountSpaceUsage } from './account-space-usage';
import { AppRoutes } from './app-routes';
import { BrowserInstallDialog, useBrowserInstall } from './browser-app';
import { readMasonryDensity, rememberDisplayPreference } from './display-preferences';
import {
  matchProjectsPath,
  projectsPath,
  projectsRoute,
  ScopedWorkspace,
  workspaceKey,
  workspaceTargetFromPath,
} from './workspace-scope';
import type { WorkspaceTarget } from './workspace-scope';
import {
  DisplayPreferenceItem,
  GlassStrengthPreferenceItem,
  HeaderPreferences,
  MasonryDensityOptions,
  MasonryDensityPreferenceItem,
  RadiusPreferenceItem,
} from './header-preferences';
import { useMediaQuery } from './use-media-query';
import { useTeamSelection } from './use-team-selection';
import { matchTvPath, tvPath, tvRoute } from './tv-route';
import { useVisualViewport } from './use-visual-viewport';
import { useWorkspace, useWorkspaceAccess, workflowDetailOptions } from './use-workspace';
import {
  scopedWorkflowPath,
  workflowGraphRoute,
  workflowOverlayState,
  workflowPath,
  workflowRouteState,
  workPath,
} from './workflow-route';
import type { WorkflowRouteState } from './workflow-route';
import type { Workflow, WorkflowFilters } from '../domain/types';
import type { Project, Replay } from '@comfyshop/api-client';
import { ActiveMark } from '../motion';

const navigation = [
  { to: '/', name: t('app.workflows') },
  { to: projectsRoute, name: t('projects.title') },
  { to: tvRoute, name: 'TV' },
  { to: '/workspace', name: t('app.workspace') },
  { to: '/machines', name: t('app.machinesNav') },
];

export function App() {
  useVisualViewport();
  const [masonryDensity, setMasonryDensity] = useState(readMasonryDensity);
  const location = useLocation();
  const { teamId, selectTeam } = useTeamSelection(
    workflowRouteState(location)?.background ?? location,
  );
  const { scope, error } = useWorkspaceAccess(teamId ? { kind: 'team', id: teamId } : undefined);

  function changeMasonryDensity(density: MasonryDensity) {
    setMasonryDensity(density);
    rememberDisplayPreference('masonryDensity', density === defaultMasonryDensity ? null : density);
  }

  return (
    <ScopedWorkspace.Provider value={scope}>
      <MasonryDensityContext.Provider value={masonryDensity}>
        <AppShell
          teamId={teamId}
          selectTeam={selectTeam}
          onMasonryDensityChange={changeMasonryDensity}
          workspaceStatus={
            teamId && !scope ? (
              <WorkspaceAccessStatus error={error}>
                <Button size="small" onClick={() => selectTeam()}>
                  {t('workspaceSharing.backToMine')}
                </Button>
              </WorkspaceAccessStatus>
            ) : undefined
          }
        />
      </MasonryDensityContext.Provider>
    </ScopedWorkspace.Provider>
  );
}

function AppShell({
  teamId,
  selectTeam,
  onMasonryDensityChange,
  workspaceStatus,
}: {
  teamId?: string;
  selectTeam: (id?: string) => void;
  onMasonryDensityChange: (density: MasonryDensity) => void;
  workspaceStatus?: ReactNode;
}) {
  const { api, state, workspace, workspaceScope, workspaceTeam, canManageWorkspace } =
    useWorkspace();
  const browserInstall = useBrowserInstall();
  const displayName = state.nickname ?? state.user ?? '';
  const queries = useQueryClient();
  const location = useLocation();
  const { key: locationKey, pathname } = location;
  const navigate = useNavigate();
  const overlay = workflowRouteState(location);
  const navigationPath = overlay?.background.pathname ?? pathname;
  const tv = matchTvPath(navigationPath);
  const tvEditor = !!tv?.params.tvId;
  const hideHeader = tvEditor || !!matchPath(workflowGraphRoute, navigationPath);
  const projectRoute = matchProjectsPath(navigationPath);
  const navigationScope = workspaceTargetFromPath(navigationPath);
  const resetToken =
    pathname === '/reset-password'
      ? (new URLSearchParams(location.search).get('token') ?? undefined)
      : undefined;
  const confirmToken =
    pathname === '/confirm-email'
      ? (new URLSearchParams(location.search).get('token') ?? undefined)
      : undefined;
  const [switchingSpace, setSwitchingSpace] = useState(false);
  const narrowAccount = useMediaQuery('(max-width: 520px)');
  const [accountMenuView, setAccountMenuView] = useState<'account' | 'density' | 'returned'>(
    'account',
  );
  const showDensity = narrowAccount && accountMenuView === 'density';
  const returnToAccountMenu = () => setAccountMenuView('returned');
  const [account, setAccount] = useState<{
    section: AccountSection;
    open: boolean;
    teamId?: string;
  }>({
    section: 'settings',
    open: false,
  });
  const managedTeam =
    canManageWorkspace && workspaceTeam?.id === account.teamId ? workspaceTeam : undefined;
  const setAccountOpen = (open: boolean) => setAccount((previous) => ({ ...previous, open }));
  const [login, setLogin] = useState<{
    locationKey: string;
    action?: () => void | Promise<void>;
    reason?: string;
  } | null>(null);
  const [toast, setToast] = useState<{
    open: boolean;
    text: string;
    id: number;
    replacement?: boolean;
    action?: NoticeAction;
  }>({ open: false, text: '', id: 0 });
  const headerRef = useRef<HTMLElement>(null);
  const homeRef = useRef<HTMLAnchorElement>(null);
  const accountRef = useRef<HTMLButtonElement>(null);
  const guestInstallRef = useRef<HTMLButtonElement>(null);
  const spaceSwitchSource = useRef<HTMLElement | null>(null);
  const loginSource = useRef<HTMLElement | null>(null);
  const workflowSource = useRef<{ backgroundKey: string; source: HTMLElement } | null>(null);
  const restoreHomeFocus = () => homeRef.current?.focus({ preventScroll: true });
  function openSpaceSwitcher(source: HTMLElement | null) {
    spaceSwitchSource.current = source;
    setSwitchingSpace(true);
  }
  // 登录成功后焦点交给页面主体，不在页头某个控件上留下焦点框。放弃登录则回到首页链接。
  const focusPage = () => {
    const page = document.querySelector('main');
    if (!page) return false;
    page.tabIndex = -1;
    page.focus({ preventScroll: true });
    return true;
  };
  const restoreSessionFocus = () => {
    if (!accountRef.current || !focusPage()) restoreHomeFocus();
  };
  const notify = useCallback(
    (text: string, action?: NoticeAction) =>
      setToast(({ id, open }) => ({ open: true, text, id: id + 1, action, replacement: open })),
    [],
  );
  const runAction = useCallback(
    async (action: () => void | Promise<void>) => {
      try {
        await action();
      } catch (error) {
        notify(error instanceof Error ? error.message : t('app.theActionFailed'));
      }
    },
    [notify],
  );
  const requireAuth = useCallback<RequireAuth>(
    (source, action, reason) => {
      if (!state.user) {
        loginSource.current = source;
        setLogin({ locationKey, action, reason });
      } else if (action) void runAction(action);
    },
    [state.user, runAction, locationKey, setLogin],
  );
  function openWorkflowOverlay(path: string, source: HTMLElement, overlay: WorkflowRouteState) {
    workflowSource.current = { backgroundKey: location.key, source };
    void navigate(path, { state: overlay, preventScrollReset: true });
  }
  function openWorkflow(
    workflow: Workflow,
    source: HTMLElement,
    {
      filters,
      replay,
      versionId,
      fromWorkspaceSearch,
    }: {
      filters?: WorkflowFilters;
      replay?: Replay;
      versionId?: string;
      fromWorkspaceSearch?: { target?: WorkspaceTarget };
    } = {},
  ) {
    const searchTarget = fromWorkspaceSearch?.target;
    const path = scopedWorkflowPath(workflowPath(workflow.id, versionId), searchTarget);
    const target =
      searchTarget ??
      (fromWorkspaceSearch
        ? workspaceScope
        : (workspaceTargetFromPath(pathname) ?? workspaceScope));
    const detailScope =
      target?.kind === 'shared' && target.id === state.userId ? undefined : target;
    // 先用列表里的资料打开弹框，详情随后在后台刷新，点卡片不必等一次请求。
    const detailKey = workflowDetailOptions(
      api,
      state.userId,
      workflow.id,
      versionId,
      detailScope,
    ).queryKey;
    if (!queries.getQueryData(detailKey)) {
      queries.setQueryData(detailKey, workflow);
      void queries.invalidateQueries({ queryKey: detailKey, exact: true });
    }
    const overlay = workflowOverlayState(location, replay, filters);
    if (searchTarget || target?.kind === 'shared') overlay.workspace = target;
    const projectId = fromWorkspaceSearch
      ? undefined
      : matchProjectsPath(pathname)?.params.projectId;
    if (projectId) {
      const project = queries.getQueryData<Project>(
        projectDetailKey(state.userId, target, projectId),
      );
      if (project?.archivedAt === null) overlay.projectId = projectId;
    }
    if (overlay.replaySource)
      queries.setQueryData(
        ['workflow-route-replay', state.userId, overlay.replaySource, ...workspaceKey(target)],
        replay,
      );
    openWorkflowOverlay(path, source, overlay);
  }
  function restoreWorkflowFocus(backgroundKey: string) {
    const origin = workflowSource.current;
    if (origin?.backgroundKey === backgroundKey && origin.source.isConnected)
      origin.source.focus({ preventScroll: true });
    else restoreHomeFocus();
  }
  function restoreLoginFocus() {
    const source = loginSource.current;
    loginSource.current = null;
    const dialog = source?.closest('[role="dialog"]');
    const heading = dialog?.isConnected ? dialog.querySelector<HTMLElement>('h2[tabindex]') : null;
    if (source?.isConnected && !source.matches(':disabled')) return source.focus();
    if (heading) return heading.focus({ preventScroll: true });
    // 页头的登录按钮在登录后换成账户菜单，原来的触发元素已经不在。
    if (accountRef.current && focusPage()) return;
    const target = homeRef.current;
    target?.focus({ preventScroll: true });
  }
  useEffect(() => {
    const root = document.documentElement;
    const markPointer = () => root.setAttribute('data-pointer-focus', '');
    const markKeyboard = (event: KeyboardEvent) => {
      // Esc 沿用原来的输入方式，Radix 将焦点还给触发控件时也沿用原来的提示。
      if (event.isComposing || ['Escape', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key))
        return;
      const target = event.target;
      if (
        (event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete') &&
        !event.metaKey &&
        !event.ctrlKey &&
        target instanceof HTMLElement &&
        (target.isContentEditable || target.matches('input, textarea'))
      )
        return;
      root.removeAttribute('data-pointer-focus');
    };
    window.addEventListener('pointerdown', markPointer, true);
    window.addEventListener('keydown', markKeyboard, true);
    return () => {
      window.removeEventListener('pointerdown', markPointer, true);
      window.removeEventListener('keydown', markKeyboard, true);
      root.removeAttribute('data-pointer-focus');
    };
  }, []);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (hideHeader || !header) return;

    const root = document.documentElement;
    const measure = () =>
      root.style.setProperty('--app-sticky-header-height', `${header.offsetHeight}px`);
    const markScrolled = () => header.toggleAttribute('data-scrolled', window.scrollY > 0);
    const observer = new ResizeObserver(measure);
    measure();
    markScrolled();
    observer.observe(header);
    window.addEventListener('scroll', markScrolled, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', markScrolled);
      root.style.removeProperty('--app-sticky-header-height');
      header.removeAttribute('data-scrolled');
    };
  }, [hideHeader]);
  if (login && login.locationKey !== locationKey) setLogin(null);
  // 会话在别处失效时关掉账号设置，下次登录不会自己弹出来。
  if (account.open && (!state.user || (account.teamId && !managedTeam))) setAccountOpen(false);
  if (switchingSpace && !state.user) setSwitchingSpace(false);
  return (
    <Tooltip.Provider delayDuration={400}>
      <NotificationLayer
        id={toast.id}
        open={toast.open}
        replacement={toast.replacement}
        text={toast.text}
        action={toast.action}
        placement={pathname.startsWith('/workflows/') ? 'top' : 'bottom'}
        onAction={(action) => void runAction(action)}
        onClose={() =>
          setToast((previous) =>
            previous.id === toast.id ? { ...previous, open: false } : previous,
          )
        }
      >
        <Notify.Provider value={notify}>
          <CardActions.Provider
            value={{
              openWorkflow: (workflow, source, filters) =>
                openWorkflow(workflow, source, { filters }),
              favorite: (workflow, source) =>
                requireAuth(
                  source,
                  async () => {
                    const saved = await workspace.toggleFavorite(workflow.id);
                    if (workspaceTeam)
                      notify(
                        t(saved ? 'teams.favoritedIn' : 'teams.unfavoritedIn', workspaceTeam.name),
                      );
                  },
                  t('app.signInToSaveThisWorkflow'),
                ),
            }}
          >
            <header ref={headerRef} className="app-header ui-glass" hidden={hideHeader}>
              <div className="header-inner">
                <Button asChild variant="ghost" className="brand">
                  <Link
                    ref={homeRef}
                    to="/"
                    aria-label={t('app.comfyshopHome')}
                    onClick={() => window.scrollTo({ top: 0 })}
                  >
                    <Logo wordmark />
                  </Link>
                </Button>
                <nav className="main-nav" aria-label={t('app.mainNavigation')}>
                  {navigation.map((item) => {
                    const projects = item.to === projectsRoute;
                    const tvs = item.to === tvRoute;
                    const active = projects
                      ? !!projectRoute
                      : tvs
                        ? !!tv
                        : !projectRoute &&
                          !tv &&
                          (navigationPath === item.to ||
                            (item.to === '/'
                              ? navigationPath.startsWith('/workflows/')
                              : navigationPath.startsWith(item.to + '/')));
                    return (
                      <Button key={item.to} asChild variant="ghost">
                        <Link
                          to={
                            projects
                              ? projectsPath(navigationScope)
                              : tvs
                                ? tvPath(navigationScope)
                                : item.to
                          }
                          aria-current={active ? 'page' : undefined}
                        >
                          {active && <ActiveMark group="main-nav" />}
                          {item.name}
                        </Link>
                      </Button>
                    );
                  })}
                </nav>
                <div className="header-actions">
                  {!hideHeader && !workspaceStatus && (state.userId || state.ready) && (
                    <WorkspaceSearch
                      key={`${state.userId ?? ''}:${teamId ?? ''}`}
                      openWorkflow={(workflow, source, target) =>
                        openWorkflow(workflow, source, {
                          versionId: workflow.versionId,
                          fromWorkspaceSearch: { target },
                        })
                      }
                      openWork={(work, source, target) => {
                        const overlay = workflowOverlayState(location);
                        overlay.workspace = target;
                        openWorkflowOverlay(
                          scopedWorkflowPath(workPath(work), target),
                          source,
                          overlay,
                        );
                      }}
                    />
                  )}
                  <HeaderPreferences
                    install={
                      !state.user && browserInstall.available ? browserInstall.install : undefined
                    }
                    installOpen={browserInstall.open}
                    installTrigger={!state.user ? guestInstallRef : undefined}
                  />
                  {state.user ? (
                    <DropdownMenu.Root
                      onOpenChange={(open) => open && setAccountMenuView('account')}
                    >
                      <DropdownMenu.Trigger asChild>
                        <Button
                          ref={accountRef}
                          className="account-button"
                          variant="ghost"
                          aria-label={
                            workspaceTeam
                              ? t('app.accountInTeam', displayName, workspaceTeam.name)
                              : t('app.accountFor', displayName)
                          }
                        >
                          <span className="account-avatars" data-team={!!workspaceTeam}>
                            <ProfileAvatar name={displayName} src={state.avatarUrl} />
                            {workspaceTeam && (
                              <ProfileAvatar
                                className="account-team-avatar"
                                name={workspaceTeam.name}
                                src={workspaceTeam.avatarUrl}
                              />
                            )}
                          </span>
                          <span className="account-name">{workspaceTeam?.name ?? displayName}</span>
                          <ChevronDownIcon />
                        </Button>
                      </DropdownMenu.Trigger>
                      <DropdownMenu.Portal>
                        <DropdownMenu.Content
                          className="ui-menu account-menu"
                          sideOffset={8}
                          align="end"
                          {...(showDensity && {
                            'aria-labelledby': undefined,
                            'aria-label': t('app.experimentalMasonryDensity'),
                          })}
                          onEscapeKeyDown={(event) => {
                            if (!showDensity) return;
                            event.preventDefault();
                            returnToAccountMenu();
                          }}
                          onKeyDown={(event) => {
                            if (!showDensity || event.key !== 'ArrowLeft') return;
                            event.preventDefault();
                            returnToAccountMenu();
                          }}
                          onCloseAutoFocus={(event) => {
                            if (switchingSpace || account.open || browserInstall.open)
                              event.preventDefault();
                          }}
                        >
                          {showDensity ? (
                            <MasonryDensityOptions
                              onChange={onMasonryDensityChange}
                              onBack={returnToAccountMenu}
                            />
                          ) : (
                            <>
                              {(!teamId || workspaceTeam) && (
                                <div className="account-menu-space">
                                  {workspaceTeam && (
                                    <DropdownMenu.Label className="account-menu-identity">
                                      <strong>{workspaceTeam.name}</strong>
                                      <span className="muted">
                                        {displayName} · {t(`teams.${workspaceTeam.role}`)}
                                      </span>
                                    </DropdownMenu.Label>
                                  )}
                                  <AccountSpaceUsage />
                                </div>
                              )}
                              <DropdownMenu.Item
                                className="ui-menu-item"
                                onSelect={() => openSpaceSwitcher(accountRef.current)}
                              >
                                {t('teams.switcher')}
                              </DropdownMenu.Item>
                              {workspaceTeam && canManageWorkspace && (
                                <>
                                  <DropdownMenu.Item
                                    className="ui-menu-item"
                                    onSelect={() =>
                                      setAccount({
                                        section: 'team-profile',
                                        open: true,
                                        teamId: workspaceTeam.id,
                                      })
                                    }
                                  >
                                    {t('teams.profile')}
                                  </DropdownMenu.Item>
                                  <DropdownMenu.Item
                                    className="ui-menu-item"
                                    onSelect={() =>
                                      setAccount({
                                        section: 'team-events',
                                        open: true,
                                        teamId: workspaceTeam.id,
                                      })
                                    }
                                  >
                                    {t('teamEvents.menu')}
                                  </DropdownMenu.Item>
                                </>
                              )}
                              <DropdownMenu.Item className="ui-menu-item" asChild>
                                <Link to="/workspace/artworks">
                                  {t(workspaceTeam ? 'teams.works' : 'app.myWorks')}
                                </Link>
                              </DropdownMenu.Item>
                              <DropdownMenu.Item className="ui-menu-item" asChild>
                                <Link to="/skill">{t('app.installSkill')}</Link>
                              </DropdownMenu.Item>
                              {browserInstall.available && (
                                <DropdownMenu.Item
                                  className="ui-menu-item"
                                  onSelect={browserInstall.install}
                                >
                                  {t('browserApp.install')}
                                </DropdownMenu.Item>
                              )}
                              <DropdownMenu.Item
                                className="ui-menu-item"
                                onSelect={() => setAccount({ section: 'profile', open: true })}
                              >
                                {t('app.profile')}
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                className="ui-menu-item"
                                onSelect={() => setAccount({ section: 'settings', open: true })}
                              >
                                {t('app.accountSettings')}
                              </DropdownMenu.Item>
                              <DropdownMenu.Item
                                className="ui-menu-item"
                                onSelect={() =>
                                  setAccount({ section: 'notifications', open: true })
                                }
                              >
                                {t('webPush.settings')}
                              </DropdownMenu.Item>
                              <GlassStrengthPreferenceItem />
                              <RadiusPreferenceItem />
                              <DisplayPreferenceItem
                                preference="fullWidth"
                                label={t('app.experimentalFullWidth')}
                              />
                              <MasonryDensityPreferenceItem
                                onChange={onMasonryDensityChange}
                                onOpenPanel={
                                  narrowAccount ? () => setAccountMenuView('density') : undefined
                                }
                                restoreFocus={accountMenuView === 'returned'}
                              />
                              <DisplayPreferenceItem
                                preference="workflowFullscreen"
                                label={t('app.experimentalWorkflowFullscreen')}
                              />
                              <DropdownMenu.Item
                                className="ui-menu-item"
                                onSelect={() => {
                                  void runAction(async () => {
                                    await workspace.signOut();
                                    void navigate('/', { replace: true });
                                  });
                                }}
                              >
                                {t('app.signOut')}
                              </DropdownMenu.Item>
                            </>
                          )}
                        </DropdownMenu.Content>
                      </DropdownMenu.Portal>
                    </DropdownMenu.Root>
                  ) : (
                    <Button
                      className="header-login"
                      disabled={!state.ready}
                      onClick={(event) => requireAuth(event.currentTarget)}
                    >
                      {t('app.signIn')}
                      <ArrowTopRightIcon />
                    </Button>
                  )}
                </div>
              </div>
            </header>
            {state.error && (
              <div className="inline-status" role="alert">
                {state.error}
                <Button size="small" onClick={() => void workspace.reload()}>
                  {t('app.retry')}
                </Button>
              </div>
            )}
            {workspaceStatus ?? (
              <AppRoutes
                key={teamId}
                openWorkflow={openWorkflow}
                onReplay={(replay, source) => openWorkflow(replay.workflow, source, { replay })}
                restoreHomeFocus={restoreHomeFocus}
                restoreSessionFocus={restoreSessionFocus}
                restoreWorkflowFocus={restoreWorkflowFocus}
                requireAuth={requireAuth}
                notify={notify}
                openSpaceSwitcher={openSpaceSwitcher}
                onExitTeam={selectTeam}
              />
            )}
            {switchingSpace && state.user && (
              <TeamSwitcher
                teamId={teamId}
                onSelect={selectTeam}
                onClose={() => setSwitchingSpace(false)}
                restoreFocus={() => {
                  const source = spaceSwitchSource.current;
                  (source?.isConnected ? source : accountRef.current)?.focus({
                    preventScroll: true,
                  });
                }}
              />
            )}
            <LoginDialog
              // 邮件里的重置链接打开同一个弹框，从「设置新密码」开始。
              key={resetToken ?? 'login'}
              open={login !== null || resetToken !== undefined}
              reason={login?.reason}
              resetToken={resetToken}
              restoreFocus={restoreLoginFocus}
              onOpenChange={(open) => {
                if (open) return;
                setLogin(null);
                if (resetToken !== undefined) void navigate('/', { replace: true });
              }}
              onSuccess={() => {
                setLogin(null);
                if (resetToken !== undefined) void navigate('/', { replace: true });
                if (login?.action) void runAction(login.action);
              }}
            />
            {confirmToken !== undefined && (
              <EmailConfirmDialog
                key={confirmToken}
                token={confirmToken}
                onClose={() => void navigate('/', { replace: true })}
              />
            )}
            <BrowserInstallDialog
              open={browserInstall.open}
              onOpenChange={browserInstall.setOpen}
              restoreFocus={() =>
                (accountRef.current ?? guestInstallRef.current ?? homeRef.current)?.focus({
                  preventScroll: true,
                })
              }
            />
            {state.user && (
              <AccountDialog
                key={state.userId}
                section={account.section}
                team={managedTeam}
                open={account.open}
                onOpenChange={setAccountOpen}
                restoreFocus={() => accountRef.current?.focus()}
                onDeleted={() => {
                  setAccountOpen(false);
                  void navigate('/', { replace: true });
                  notify(t('app.accountDeleted'));
                }}
              />
            )}
          </CardActions.Provider>
        </Notify.Provider>
      </NotificationLayer>
    </Tooltip.Provider>
  );
}
