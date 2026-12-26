import { Theme, ThemeProvider, createTheme } from '@mui/material/styles';
import { PostHogErrorBoundary } from 'posthog-js/react';
import { lazy, Suspense, useMemo, useState } from 'react';
import { AroundNavHandler, Redirect, Route, Router, Switch } from 'wouter';

import { ErrorFallback } from '~/modules/elements/error-fallback';
import LayoutWithBackgroundProvider from '~/modules/elements/layout-with-background';
import { KeyboardHelpProvider } from '~/routes/keyboard-help/context';
import routePaths from '~/routes/route-paths';
import { GraphicSetting, useSettingValue } from '~/routes/settings/settings-state';

// 电视和手机各下各的包，互不拖累
const TvHome = lazy(() => import('~/routes/tv/tv-home'));
const PhoneApp = lazy(() => import('~/routes/phone/phone-app'));


// The app navigates with base-relative paths (`menu/`). wouter v3 treats a `/` base as empty and joins it
// with the target as-is, which would turn them into document-relative URLs (`/edit/song/menu/`), so anchor
// them at the root the way wouter v2 did
const toAbsolutePath = (path: string) => (path.startsWith('/') ? path : `/${path}`);
const aroundNav: AroundNavHandler = (navigate, to, options) => navigate(toAbsolutePath(to), options);

function App() {
  const [graphicSetting] = useSettingValue(GraphicSetting);
  // Remounts the boundary (and everything below it) when "Reset Error" is clicked, since
  // PostHogErrorBoundary has no reset method of its own.
  const [errorBoundaryKey, setErrorBoundaryKey] = useState(0);

  const theme = useMemo<Theme>(
    () =>
      createTheme({
        graphicSetting,
      }),
    [graphicSetting],
  );

  return (
    <ThemeProvider theme={theme}>
      <PostHogErrorBoundary
        key={errorBoundaryKey}
        fallback={(props) => <ErrorFallback {...props} resetError={() => setErrorBoundaryKey((key) => key + 1)} />}>
        <LayoutWithBackgroundProvider>
          <KeyboardHelpProvider>
            <Router base={import.meta.env.BASE_URL} hrefs={toAbsolutePath} aroundNav={aroundNav}>
              {/* TVLab：原版菜单 / 设置 / 选歌 / 曲库管理 / 编辑器等页面已全部移除（误入会卡死电视）。
                  只保留：电视点歌页（/ 和 /tv/）、手机麦克风遥控（/remote-mic/）；其余任何路径一律重定向回 / */}
              <Suspense fallback={null}>
              <Switch>
                <Route path={routePaths.TV} component={TvHome} />
                <Route path={routePaths.REMOTE_MIC} component={PhoneApp} />
                <Route path={routePaths.INDEX} component={TvHome} />
                <Route>
                  <Redirect to="/" replace />
                </Route>
              </Switch>
              </Suspense>
            </Router>
          </KeyboardHelpProvider>
        </LayoutWithBackgroundProvider>
      </PostHogErrorBoundary>
    </ThemeProvider>
  );
}

export default App;
