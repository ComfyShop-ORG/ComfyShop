/** 缩略图按时间排列。未读到的画面保留空位，不挤动已显示的时间位置。 */
export function FilmstripFrames({
  frames,
  count = frames.length,
}: {
  frames: readonly (string | undefined)[];
  count?: number;
}) {
  return (
    <span className="media-filmstrip-frames" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => {
        const src = frames[Math.floor((index * frames.length) / count)];
        return src ? (
          <img key={index} src={src} alt="" draggable={false} loading="lazy" decoding="async" />
        ) : (
          <span key={index} />
        );
      })}
    </span>
  );
}
