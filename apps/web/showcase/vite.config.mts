/** 展示站只打包交互和样式，静态页面由同一份案例清单生成。 */
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

export default defineConfig({
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    outDir: 'dist/site',
    lib: {
      entry: fileURLToPath(new URL('./site.tsx', import.meta.url)),
      formats: ['iife'],
      name: 'ComfyShopShowcase',
      fileName: () => 'site.js',
      cssFileName: 'site',
    },
  },
});
