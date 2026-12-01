import { t } from '../app/i18n.ts';
import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
import {
  AmbientLight,
  Box3,
  DirectionalLight,
  LoadingManager,
  Mesh,
  PerspectiveCamera,
  Scene,
  Sphere,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { BufferGeometry, Material, Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

function disposeModel(model: Object3D) {
  const geometries = new Set<BufferGeometry>();
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  model.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const mesh = object as Mesh;
    geometries.add(mesh.geometry);
    for (const material of [mesh.material].flat()) materials.add(material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) {
    for (const value of Object.values(material)) {
      if (value instanceof Texture) textures.add(value as Texture);
    }
    material.dispose();
  }
  for (const texture of textures) {
    if (typeof ImageBitmap !== 'undefined' && texture.image instanceof ImageBitmap) {
      texture.image.close();
    }
    texture.dispose();
  }
}

export type ModelView = { reset: () => void };

export default function ModelPreview({
  src,
  name,
  ref,
}: {
  src: string;
  name: string;
  ref?: Ref<ModelView>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const controls = useRef<OrbitControls | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  useImperativeHandle(
    status === 'ready' ? ref : undefined,
    () => ({ reset: () => controls.current?.reset() }),
    [],
  );
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const controller = new AbortController();
    let teardown: (() => void) | undefined;

    async function preview(surface: HTMLCanvasElement) {
      const renderer = new WebGLRenderer({ canvas: surface, alpha: true, antialias: true });
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      const scene = new Scene();
      const light = new DirectionalLight(undefined, 2);
      light.position.set(3, 5, 4);
      scene.add(new AmbientLight(undefined, 1.4), light);

      const camera = new PerspectiveCamera(42);
      const orbit = new OrbitControls(camera, surface);
      controls.current = orbit;
      orbit.listenToKeyEvents(surface);
      const sphere = new Sphere();
      let fittedDistance = 0;
      const fitViewport = () => {
        const vertical = (camera.fov * Math.PI) / 360;
        const horizontal = Math.atan(Math.tan(vertical) * camera.aspect);
        const distance = (sphere.radius * 1.15) / Math.sin(Math.min(vertical, horizontal));
        if (distance === fittedDistance) return;
        if (fittedDistance) {
          // 随可用空间调整距离，保留当前旋转、平移和相对缩放，也更新重置视角。
          const scale = distance / fittedDistance;
          camera.position.sub(orbit.target).multiplyScalar(scale).add(orbit.target);
          orbit.position0.sub(orbit.target0).multiplyScalar(scale).add(orbit.target0);
        } else {
          orbit.target.copy(sphere.center);
          camera.position.copy(sphere.center).add(new Vector3(1, 0.55, 1.1).setLength(distance));
        }
        camera.near = distance / 1000;
        camera.far = distance * 100;
        orbit.maxDistance = distance * 10;
        fittedDistance = distance;
      };
      const render = () => renderer.render(scene, camera);
      const resize = () => {
        const width = Math.max(1, surface.clientWidth);
        const height = Math.max(1, surface.clientHeight);
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        if (sphere.radius > 0) fitViewport();
        camera.updateProjectionMatrix();
        orbit.update();
        render();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(surface);
      orbit.addEventListener('change', render);
      teardown = () => {
        observer.disconnect();
        orbit.removeEventListener('change', render);
        orbit.dispose();
        controls.current = null;
        disposeModel(scene);
        renderer.dispose();
        renderer.forceContextLoss();
      };
      resize();

      const response = await fetch(src, { signal: controller.signal, credentials: 'same-origin' });
      if (!response.ok) throw new Error(t('modelPreview.couldNotLoadTheModel'));
      const manager = new LoadingManager();
      // 只加载 GLB 内嵌资源。模型文件中的地址不能发起额外请求。
      manager.setURLModifier((url) => {
        if (url.startsWith('blob:') || url.startsWith('data:')) return url;
        throw new Error(t('modelPreview.theGlbReferencesExternalResources'));
      });
      const gltf = await new GLTFLoader(manager).parseAsync(await response.arrayBuffer(), '');
      if (controller.signal.aborted) {
        disposeModel(gltf.scene);
        return;
      }
      const model = gltf.scene;
      scene.add(model);
      new Box3().setFromObject(model).getBoundingSphere(sphere);
      if (!Number.isFinite(sphere.radius) || sphere.radius <= 0)
        throw new Error(t('modelPreview.invalidModelDimensions'));
      orbit.minDistance = sphere.radius / 4;
      resize();
      orbit.saveState();
      setStatus('ready');
    }

    void preview(element).catch(() => {
      if (controller.signal.aborted) return;
      teardown?.();
      teardown = undefined;
      setStatus('failed');
    });
    return () => {
      controller.abort();
      teardown?.();
    };
  }, [src]);

  return (
    <>
      <canvas
        ref={canvas}
        tabIndex={0}
        aria-label={name}
        aria-busy={status === 'loading'}
        hidden={status === 'failed'}
      />
      {status === 'loading' && <span role="status">{t('mediaPreview.loadingModel')}</span>}
      {status === 'failed' && (
        <span role="status">{t('modelPreview.previewUnavailableDownloadTheOriginalTo')}</span>
      )}
    </>
  );
}
