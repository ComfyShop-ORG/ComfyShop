import type { Tv, TvGraph, TvNode } from '@comfyshop/api-client';
import { t } from '../../../app/i18n';
import { createRequestId } from '../../../data/request-id';
import { isTaskActive } from '../../../domain/types';
import { materialFor } from '../tv-graph';
import { editedFile } from '../../media-editor/media-edit';
import { outputPosition } from './references';
import type { TurnOptions } from './turn';
import { frameSize, placeSequence, sequenceClipsByNode, sequenceTrack } from '../tv-sequence';
import {
  check,
  checkGraphLimits,
  InvalidEdit,
  digest,
  newCanvasNode,
  resolve,
  sameGraph,
  type Preview,
  type Product,
  type References,
} from './canvas';
import type { ToolInput } from './workflows';

type Cut = Extract<ToolInput, { tool: 'edit_sequence' }>;
type Geometry = Parameters<typeof newCanvasNode>[1];

function readSequence(doc: Tv, target: TvNode) {
  check(target.kind === 'sequence', 'not_sequence');
  const inputs = doc.graph.edges.filter((e) => e.target === target.id);
  const track = sequenceTrack(target, inputs);
  const clips = sequenceClipsByNode(
    [target, ...doc.graph.nodes.filter((n) => n.kind === 'image' || n.kind === 'video')],
    inputs,
    doc,
  ).get(target.id)!;
  check(track.length && clips.length === track.length, 'missing_clip');
  const segments = placeSequence(clips, new Map());
  check(segments.length === track.length, 'unknown_clip_duration');
  const sources = inputs.map((e) => resolve(doc.graph, e.source));
  for (const node of sources) {
    const task = doc.tasks[node.id];
    check(!task || !isTaskActive(task.status), 'wait_for_media');
  }
  for (const clip of segments)
    check(clip.outMs == null || clip.outMs === clip.sourceEndMs, 'clip_exceeds_source');
  return { sources, segments, durationMs: Math.round(segments.at(-1)!.end * 1000) };
}

// 同一素材的分割片段只共用输入连线，片段编号独立。完整轨道预演成功后才交给画布统一保存。
export function cutSequence(
  input: Cut,
  doc: Tv,
  refs: References,
  products: Product[],
  run: string,
  editor: Geometry,
) {
  const before = doc.graph;
  const nodes = input.clips.map((c) => resolve(before, refs.ids[c.source - 1]));
  const existing = input.target
    ? resolve(before, refs.ids[input.target - 1])
    : before.nodes.find((n) =>
        products.some(
          (p) =>
            p.slot === 'sequence' && p.index === input.index && p.id === n.id && p.source === null,
        ),
      );
  const target =
    existing ??
    newCanvasNode(before, editor, nodes[0], 'sequence', input.name ?? t('tv.kind.sequence'), null);
  check(target.kind === 'sequence', 'not_sequence');
  const wanted = new Set(nodes.map((n) => n.id));
  const edges = before.edges.filter((e) => e.target !== target.id || wanted.has(e.source));
  const connections = new Map(
    edges.filter((e) => e.target === target.id).map((e) => [e.source, e.id]),
  );
  const sequenceClips = input.clips.map(({ source, startMs, durationMs }, i) => {
    const node = nodes[i];
    const m = materialFor(node, doc);
    check(
      m && 'item' in m && (node.kind === 'video' || node.kind === 'image'),
      'missing_media ' + source,
    );
    if (node.kind === 'video')
      check(
        m.item.media.durationMs && startMs + durationMs <= m.item.media.durationMs,
        'clip_exceeds_source ' + source + ' ' + (m.item.media.durationMs ?? 0),
      );
    let edgeId = connections.get(node.id);
    if (!edgeId) {
      edgeId = createRequestId();
      connections.set(node.id, edgeId);
      edges.push({ id: edgeId, source: node.id, target: target.id });
    }
    const old = target.sequenceClips?.[i];
    const id = old?.edgeId === edgeId ? old.id : createRequestId();
    return { id, edgeId, inMs: startMs, outMs: startMs + durationMs };
  });
  const next = { ...target, name: input.name ?? target.name, sequenceClips };
  const graph: TvGraph = {
    ...before,
    nodes: existing
      ? before.nodes.map((n) => (n.id === target.id ? next : n))
      : [...before.nodes, next],
    edges,
  };
  checkGraphLimits(graph);
  const { durationMs } = readSequence({ ...doc, graph }, next);
  const changed = !sameGraph(before, graph);
  check(!existing || input.target || !changed, 'specify_existing_sequence_or_new_index');
  const objects = [{ id: next.id, name: next.name ?? t('tv.kind.sequence') }];
  const preview: Preview = {
    graph: changed ? graph : before,
    products: existing
      ? products
      : [...products, { id: next.id, source: null, slot: 'sequence', index: input.index, run }],
    expected: [],
    missing: [],
    effects: changed ? [{ op: 'edit_sequence', objects }] : [],
  };
  return { preview, timeline: { target: refs.ref(next.id), durationMs, clips: input.clips } };
}

type Render = Extract<ToolInput, { tool: 'export_sequence' }>;

function renderInputs(doc: Tv, target: TvNode, input: Render, refs: References) {
  const timeline = readSequence(doc, target);
  const { speed, gain, fadeMs, dissolveMs, captions, fps: frameRate } = input;
  const overlap = dissolveMs / 1000;
  const last = timeline.segments.length - 1;
  check(!overlap || last > 0, 'dissolve_requires_multiple_clips');
  // 交叠区只编码一次。下一段开始时，上一段尾部在同一时间窗内淡出。
  const segments = timeline.segments.map((s, i) => {
    const start = s.start / speed - i * overlap;
    const end = s.end / speed - Math.min(i + 1, last) * overlap;
    check(
      end - start + 1e-8 >= (i ? overlap : 0) &&
        Math.round(end * frameRate) > Math.round(start * frameRate),
      'clip_too_short',
    );
    return { ...s, start, end, duration: end - start };
  });
  const durationMs = Math.round(segments[last].end * 1000);
  check(
    input.durationMs == null || durationMs === input.durationMs,
    'timeline_duration_mismatch ' + durationMs,
  );
  check(durationMs >= 100 && durationMs <= 86400000, 'invalid_duration');
  check(
    [...input.tracks, ...input.overlays, ...captions].every(
      (l) => l.atMs + l.durationMs <= durationMs,
    ),
    'layer_exceeds_film',
  );
  const size = frameSize(input.ratio, input.resolution, segments[0]);
  const sources = new Map(timeline.sources.map((n) => [n.id, n]));
  function material(node: TvNode) {
    const m = materialFor(node, doc);
    check(m && 'item' in m, 'missing_media');
    return m.item;
  }
  function layer<T extends { source: number; startMs: number; durationMs: number }>(
    spec: T,
    audio: boolean,
  ) {
    const node = resolve(doc.graph, refs.ids[spec.source - 1]);
    const task = doc.tasks[node.id];
    check(!task || !isTaskActive(task.status), 'wait_for_media');
    const { media, id } = material(node);
    check(
      audio
        ? (media.kind === 'audio' || media.kind === 'video') && media.hasAudio !== false
        : media.kind === 'image' || media.kind === 'video',
      'wrong_layer_media',
    );
    check(
      media.kind === 'image'
        ? spec.startMs === 0
        : media.durationMs && spec.startMs + spec.durationMs <= media.durationMs,
      'layer_exceeds_source',
    );
    sources.set(node.id, node);
    return { ...spec, source: id, media };
  }
  const tracks = input.tracks.map((track) => layer(track, true));
  const overlays = input.overlays.map((item) => {
    const row = layer(item, false);
    const { width, height } = row.media;
    check(
      width &&
        height &&
        item.y + (item.width * size.width * height) / width / size.height <= 1.00001,
      'overlay_exceeds_frame',
    );
    return row;
  });
  const original =
    input.withAudio &&
    gain > 0 &&
    segments.some((s) => s.media.video && s.media.hasAudio !== false);
  const common = {
    ...size,
    frameRate,
    withAudio: original || tracks.length > 0,
    gain: original ? gain : 0,
    speed,
    fadeMs,
    dissolveMs,
    captions,
  };
  const options = { ...common, tracks, overlays };
  // 复用键只含稳定的源文件编号、剪辑点与合成参数，不含会变化的地址和临时节点序号。
  const byEdge = new Map(
    doc.graph.edges
      .filter((e) => e.target === target.id)
      .map((e) => [e.id, material(sources.get(e.source)!).id]),
  );
  const inputs = segments.map((s) => byEdge.get(s.edgeId)!);
  const key = digest([
    target.id,
    common,
    segments.map((s, i) => [inputs[i], s.inMs, s.sourceEndMs]),
    [tracks, overlays].map((layers) => layers.map((l) => ({ ...l, media: undefined }))),
  ]);
  inputs.push(...tracks.map((t) => t.source), ...overlays.map((o) => o.source));
  return { sources: [...sources.values()], segments, options, key, inputs, durationMs };
}

async function approveSources(sources: TvNode[], scope: Set<string>, port: TurnOptions) {
  const unapproved = sources.filter((s) => !scope.has(s.id));
  if (!unapproved.length) return;
  check(
    await port.approve([
      {
        op: 'inspect_sources',
        objects: unapproved.map((n) => ({ id: n.id, name: n.name ?? n.kind })),
      },
    ]),
    'cancelled',
  );
  for (const n of unapproved) scope.add(n.id);
}

export async function renderSequence(
  input: Render | Extract<ToolInput, { tool: 'deliver_video' }>,
  doc: Tv,
  products: Product[],
  port: TurnOptions,
  scope: Set<string>,
  progress: (value: string) => void,
) {
  const { refs, get, signal, api } = port;
  const target = resolve(doc.graph, refs.ids[input.target - 1]);
  const preview: Preview = { graph: doc.graph, products, effects: [], missing: [], expected: [] };
  if (input.tool === 'deliver_video') {
    const m = materialFor(target, doc);
    check(m && 'item' in m && m.item.media.video && m.item.media.durationMs, 'missing_video');
    const { item: asset } = m;
    const { width, height, hasAudio, durationMs } = asset.media;
    await approveSources([target], scope, port);
    const { verifyMp4 } = await import('../tv-sequence-export');
    const timing = await verifyMp4(asset.media, signal);
    check(timing, 'invalid_mp4');
    const remote = await api.tv(doc.id, signal);
    const selected = materialFor(resolve(remote.graph, target.id), remote);
    check(
      get().editable && selected && 'item' in selected && selected.item.id === asset.id,
      'input_changed',
    );
    preview.effects = [
      {
        op: 'export_sequence',
        video: asset.id,
        objects: [{ id: target.id, name: target.name ?? asset.filename }],
      },
    ];
    return {
      preview,
      asset,
      inputs: [asset.id],
      cuts: input.review ? [timing.videoEndMs] : undefined,
      receipt: {
        target: input.target,
        format: 'MP4',
        ...outputPosition(remote, target.id, asset.id),
        ...timing,
        original: true,
        reused: true,
        durationMs,
        width,
        height,
        hasAudio,
      },
    };
  }
  const { sources, segments, options, key, inputs, durationMs } = renderInputs(
    doc,
    target,
    input,
    refs,
  );
  const name = target.name ?? t('tv.kind.sequence');
  const reuse = products.findLast(
    (p) =>
      p.render?.key === key &&
      doc.graph.nodes.some(
        (n) => n.id === p.id && n.assetId === p.render?.asset && n.activeOutput === 'input',
      ),
  );
  const old = reuse?.render && doc.assets[reuse.render.asset];
  const summary =
    t('tv.sequence.summary', segments.length, (durationMs / 1000).toFixed(2)) +
    ' · ' +
    options.width +
    ' × ' +
    options.height +
    ' · MP4';
  const effects = [
    { op: 'export_sequence', objects: [{ id: target.id, name: name + ' · ' + summary }] },
  ];
  const { exportSequence, verifyMp4 } = await import('../tv-sequence-export').catch(() => {
    throw new InvalidEdit('export_unavailable');
  });
  let blob: Blob | undefined;
  let asset = old;
  if (!asset) {
    await approveSources(sources, scope, port);
    if (port.chat.preferences.approval !== 'auto') check(await port.approve(effects), 'cancelled');
    signal.throwIfAborted();
    check(get().editable, 'read_only');
    blob = await exportSequence(segments, options, signal, (percent) =>
      progress(t('tv.sequence.export') + ' ' + Math.round(percent) + '%'),
    );
    signal.throwIfAborted();
    const remote = await api.tv(doc.id, signal);
    check(get().editable, 'read_only');
    check(
      sameGraph(get().graph, doc.graph) &&
        key === renderInputs(remote, resolve(remote.graph, target.id), input, refs).key,
      'input_changed',
    );
    const [uploaded] = await port.saveEdited([editedFile(blob, name, 'timeline.mp4')], signal);
    signal.throwIfAborted();
    check(uploaded && get().editable, 'read_only');
    asset = uploaded;
  }
  const { media } = asset;
  check(
    media.kind === 'video' &&
      media.video &&
      media.width === options.width &&
      media.height === options.height &&
      media.durationMs &&
      Math.abs(media.durationMs - durationMs) <= Math.ceil(1000 / input.fps) + 25 &&
      media.hasAudio === options.withAudio,
    'export_verification_failed',
  );
  const timing = await verifyMp4(media, signal, blob);
  check(
    timing && Math.abs(timing.videoEndMs - durationMs) <= Math.ceil(1000 / input.fps),
    'export_verification_failed',
  );
  const cuts = input.review ? segments.map((s) => Math.round(s.end * 1000)) : undefined;
  const settings = {
    ...timing,
    gain: options.gain,
    speed: input.speed,
    fps: input.fps,
    fadeMs: input.fadeMs,
    dissolveMs: input.dissolveMs,
    overlays: input.overlays.length,
    captions: input.captions.length,
  };
  let output = reuse?.id;
  if (!old || !output) {
    const node = newCanvasNode(doc.graph, get(), target, 'video', asset.filename, null);
    node.assetId = asset.id;
    node.activeOutput = 'input';
    preview.graph = { ...doc.graph, nodes: [...doc.graph.nodes, node] };
    checkGraphLimits(preview.graph);
    preview.products = [
      ...products,
      {
        id: node.id,
        source: null,
        slot: 'export',
        index: 1,
        run: port.id,
        render: {
          key,
          asset: asset.id,
          cuts,
          mix: {
            ...settings,
            timeline: target.id,
            tracks: input.tracks.map(({ source, ...track }, i) => ({
              ...track,
              node: refs.ids[source - 1],
              asset: options.tracks[i].source,
            })),
          },
        },
      },
    ];
    get().rememberAsset(asset);
    output = node.id;
  } else if (cuts && !reuse?.render?.cuts) {
    // 首次只导出，之后才获准审片。只补会话的剪辑点，不改动原文件或画布。
    preview.products = products.map((p) =>
      p === reuse && p.render ? { ...p, render: { ...p.render, cuts } } : p,
    );
  }
  // 交付回执只指向已核验的成片节点。链接由当前画布解析，不持久化下载地址。
  preview.effects = [
    {
      op: 'export_sequence',
      objects: [{ id: output, name: name + ' · ' + summary }],
    },
  ];
  return {
    preview,
    asset,
    inputs,
    cuts,
    receipt: {
      target: refs.ref(output),
      format: 'MP4',
      reused: !!old,
      timelineDurationMs: durationMs,
      durationMs: media.durationMs,
      sourceSizes: [
        ...new Set(
          segments.map(({ media: m }) => (m.width && m.height ? m.width + '×' + m.height : null)),
        ),
      ].filter(Boolean),
      width: media.width,
      height: media.height,
      hasAudio: media.hasAudio,
      ...settings,
      clips: segments.length,
      tracks: input.tracks.length,
    },
  };
}
