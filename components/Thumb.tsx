/** A small tall preview of a library file: the picture, the video's first frame, or a note sign for sound. */
export default function Thumb({ item, size = 56 }: { item?: { id: string; kind: string } | null; size?: number }) {
  const style = { width: size, height: Math.round((size * 16) / 9) };
  if (!item) return <span className="thumb" style={style} aria-hidden />;
  if (item.kind === "image") return <img className="thumb" style={style} src={`/api/media/${item.id}`} alt="" loading="lazy" />;
  if (item.kind === "video") return <video className="thumb" style={style} src={`/api/media/${item.id}#t=0.1`} muted playsInline preload="metadata" />;
  return <span className="thumb sound" style={style} aria-hidden>♪</span>;
}
