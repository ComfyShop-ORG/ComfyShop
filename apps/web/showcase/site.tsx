import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MediaMasonry, type MediaRendererProps } from '@comfyshop/media';
import '@comfyshop/tokens/styles.css';
import '@comfyshop/media/styles.css';
import './site.css';

interface Case {
  id: string;
  href: string;
  title: string;
  cover: string;
  width: number;
  height: number;
  requirement: string;
  needsModel: boolean;
}

const en = document.documentElement.lang === 'en';
const filters = en
  ? ['All', 'No extra models', 'Model required']
  : ['全部', '无需额外模型', '需要模型'];

function CaseCard({ data: item }: MediaRendererProps<Case>) {
  return (
    <a className="case" href={item.href}>
      <img src={item.cover} alt="" width={item.width} height={item.height} loading="lazy" />
      <strong>{item.title}</strong>
      <small>{item.requirement}</small>
    </a>
  );
}

function Cases({ items }: { items: Case[] }) {
  const [filter, select] = useState(0);
  const title = en ? 'Featured cases' : '精选案例';
  return (
    <>
      <div className="row">
        <h2>{title}</h2>
        <div className="filters" role="group" aria-label={en ? 'Models' : '模型要求'}>
          {filters.map((label, i) => (
            <button key={label} aria-pressed={filter === i} onClick={() => select(i)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <MediaMasonry
        items={items.filter((item) => !filter || item.needsModel === (filter === 2))}
        resetKey={String(filter)}
        label={title}
        render={CaseCard}
        fillSparse
      />
    </>
  );
}

const gallery = document.getElementById('cases');
if (gallery) {
  const items = JSON.parse(document.getElementById('catalog')!.textContent) as Case[];
  createRoot(gallery).render(<Cases items={items} />);
}

const compare = document.querySelector<HTMLInputElement>('.compare input');
compare?.addEventListener('input', () => {
  compare.parentElement?.style.setProperty('--split', compare.value + '%');
});

// WebKit 可能忽略无声视频的默认字幕。仅在初次加载时补选，尊重之后的手动切换。
for (const player of document.querySelectorAll<HTMLVideoElement>('#films video')) {
  const selectTrack = () => {
    const preferred = player.querySelector<HTMLTrackElement>('track[default]');
    if (preferred && !Array.from(player.textTracks).some((track) => track.mode === 'showing'))
      preferred.track.mode = 'showing';
  };
  if (player.readyState >= HTMLMediaElement.HAVE_METADATA) selectTrack();
  else player.addEventListener('loadedmetadata', selectTrack, { once: true });
}

const films = document.querySelectorAll<HTMLButtonElement>('[data-film]');
for (const button of films) {
  button.addEventListener('click', () => {
    for (const other of films) {
      const active = button === other;
      other.setAttribute('aria-pressed', String(active));
      const player = document.getElementById(other.dataset.film!) as HTMLVideoElement;
      player.hidden = !active;
      if (!active) player.pause();
    }
  });
}

const search = document.querySelector<HTMLInputElement>('input[type="search"]');
search?.addEventListener('input', () => {
  const term = search.value.trim().toLowerCase();
  let count = 0;
  for (const link of document.querySelectorAll<HTMLAnchorElement>('[data-index]')) {
    link.hidden = !link.dataset.index!.includes(term);
    if (!link.hidden) count += 1;
  }
  document.getElementById('empty')!.hidden = count !== 0;
});
