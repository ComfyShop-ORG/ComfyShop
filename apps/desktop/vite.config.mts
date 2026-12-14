/** 仅在桌面构建替换页面入口。共享路由、导航、工作流弹框和业务组件使用 Web 源码。 */
import { fileURLToPath } from 'node:url';
import web from '../web/vite.config.ts';

export default {
  ...web,
  resolve: {
    ...web.resolve,
    dedupe: ['react-router', 'react', 'react-dom', '@tanstack/react-query', '@comfyshop/ui'],
    alias: {
      ...web.resolve?.alias,
      '../features/catalog/catalog-page': fileURLToPath(
        new URL('./web/catalog-page.tsx', import.meta.url),
      ),
      '../features/machines/machines-page': fileURLToPath(
        new URL('./web/machines-page.tsx', import.meta.url),
      ),
    },
  },
};
